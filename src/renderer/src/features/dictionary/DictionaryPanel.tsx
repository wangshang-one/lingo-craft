import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Search } from 'lucide-react'
import { useI18n } from '@/i18n'
import { Input } from '@/ui/input'
import { Button } from '@/ui/button'
import { Alert } from '@/ui/alert'
import type {
  DictionaryReadingContext,
  JapaneseToken
} from '../../../../shared/contracts/dictionary'
import type { AskAssistant } from '../../../../shared/contracts/ai'
import type { OpenSource } from '../../../../shared/contracts/reader'
import type { useDictionary } from './useDictionary'
import { DictionaryResults } from './DictionaryResults'

// 0116: a word sent from the reader ("full entry"), looked up on the Dictionary
// page. A longer selection is split into words to choose from; the place it was
// met goes with a saved word until the search is changed by hand.
export function DictionaryPanel({
  request,
  dictionary,
  speak,
  askAssistant,
  onOpenSource
}: {
  request: DictionaryReadingContext & { key: string }
  // The page's dictionary state, so installing or changing dictionaries on the
  // page also updates these results.
  dictionary: ReturnType<typeof useDictionary>
  speak?: (text: string) => React.ReactNode
  askAssistant?: AskAssistant
  // Back to the place in the text the word came from.
  onOpenSource?: OpenSource
}): React.JSX.Element {
  const { t } = useI18n()
  const [tokens, setTokens] = useState<readonly JapaneseToken[]>([])
  const [selected, setSelected] = useState<number | null>(null)
  const [attached, setAttached] = useState(false)
  const [analyzing, setAnalyzing] = useState(false)
  const [failed, setFailed] = useState(false)
  const generation = useRef(0)
  useEffect(() => {
    const version = ++generation.current
    setTokens([])
    setSelected(null)
    setAttached(!!request.excerpt)
    setFailed(false)
    const text = request.text.trim()
    dictionary.setQuery(text.length <= 64 ? text : '')
    if (!text || /^[\x20-\x7e]+$/.test(text)) {
      setAnalyzing(false)
      return
    }
    setAnalyzing(true)
    void window.dictionary
      .analyze(text)
      .catch(() => null)
      .then((result) => {
        if (generation.current !== version) return
        setAnalyzing(false)
        if (!result?.ok) {
          setFailed(true)
          return
        }
        setTokens(result.tokens)
        if (result.tokens.length && (text.length > 64 || result.tokens.length > 1)) {
          setSelected(0)
          dictionary.setQuery(result.tokens[0].text)
        } else if (result.tokens.length) setSelected(0)
      })
    return () => {
      generation.current++
    }
  }, [request.key])
  function search(query: string) {
    generation.current++
    setAnalyzing(false)
    setAttached(false)
    setSelected(null)
    dictionary.setQuery(query)
  }
  return (
    <section className="space-y-3" data-dictionary-panel>
      {request.excerpt && onOpenSource && (
        <Button
          size="xs"
          variant="ghost"
          onClick={() =>
            onOpenSource(
              {
                kind: 'excerpt',
                id: request.excerpt!.assetId,
                assetId: request.excerpt!.assetId,
                edition: request.excerpt!.edition
              },
              request.excerpt!.anchor
            )
          }
          data-lookup-back
        >
          <ArrowLeft aria-hidden="true" />
          {t('lookupBackToText')}
        </Button>
      )}
      <div className="relative">
        <Search
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          className="h-11 pl-9 text-base"
          type="search"
          lang="ja"
          value={dictionary.query}
          onChange={(event) => search(event.target.value)}
          maxLength={64}
          placeholder={t('dictionarySearchPlaceholder')}
          aria-label={t('dictionarySearchPlaceholder')}
          data-dictionary-panel-search
        />
      </div>
      {attached && (
        <div className="rounded-md border p-2 text-xs" data-lookup-source>
          <p className="font-medium">
            {request.sourceName ?? t('assistantSelection')}
            {request.excerpt?.anchor.kind === 'pdf-text' &&
              ` · ${t('assistantPage', { page: request.excerpt.anchor.page })}`}
          </p>
          <p className="mt-1 line-clamp-3 whitespace-pre-wrap break-words">{request.text}</p>
        </div>
      )}
      {analyzing && (
        <p className="text-xs text-muted-foreground" role="status">
          {t('lookupAnalyzing')}
        </p>
      )}
      {failed && <Alert>{t('lookupAnalysisUnavailable')}</Alert>}
      {tokens.length > 1 && (
        <div className="flex flex-wrap gap-1" aria-label={t('lookupChooseWord')} data-lookup-tokens>
          {tokens.map((token, index) => (
            <Button
              key={`${token.start}:${token.end}`}
              size="xs"
              variant={selected === index ? 'secondary' : 'outline'}
              aria-pressed={selected === index}
              data-lookup-token={index}
              title={token.base !== token.text ? `${token.text} → ${token.base}` : token.text}
              onClick={() => {
                generation.current++
                setAnalyzing(false)
                setSelected(index)
                setAttached(!!request.excerpt)
                dictionary.setQuery(token.text)
              }}
            >
              {token.text}
            </Button>
          ))}
        </div>
      )}
      {dictionary.searching && (
        <p className="text-xs text-muted-foreground" role="status" data-lookup-searching>
          {t('lookupSearching')}
        </p>
      )}
      {!dictionary.searchable && dictionary.status && <Alert>{t('lookupNoDictionary')}</Alert>}
      <DictionaryResults
        query={dictionary.query}
        result={dictionary.result}
        searching={dictionary.searching}
        pack={dictionary.status?.pack ?? null}
        onLookup={search}
        speak={speak}
        askAssistant={askAssistant}
        excerpt={attached ? request.excerpt : undefined}
      />
    </section>
  )
}
