import { useI18n } from '@/i18n'
import { Button } from '@/ui/button'
import { Card } from '@/ui/card'
import { Alert } from '@/ui/alert'
import type {
  DictionaryLookupResult,
  DictionaryPackInfo
} from '../../../../shared/contracts/dictionary'
import type { ExcerptInput } from '../../../../shared/contracts/words'
import type { AskAssistant } from '../../../../shared/contracts/ai'
import { EntryView } from './EntryView'
import { DictionaryFrame } from './DictionaryFrame'
import { useSavedWords } from './useSavedWords'

export function DictionaryResults({
  query,
  result,
  searching,
  pack,
  onLookup,
  speak,
  askAssistant,
  excerpt
}: {
  query: string
  result: DictionaryLookupResult | null
  searching: boolean
  pack: DictionaryPackInfo | null
  onLookup(query: string): void
  speak?: (text: string) => React.ReactNode
  askAssistant?: AskAssistant
  excerpt?: ExcerptInput
}): React.JSX.Element {
  const { t } = useI18n()
  const { saved, toggle, problem, busy, completed } = useSavedWords(
    result?.ok ? result.entries : [],
    excerpt
  )
  return (
    <>
      {problem && (
        <Alert variant="destructive">
          {t(problem === 'record_newer' ? 'recordNewer' : 'selectionFailed')}
        </Alert>
      )}
      {completed && (
        <p className="text-xs text-muted-foreground" role="status" data-lookup-saved>
          {t('lookupWordsUpdated')}
        </p>
      )}
      {result?.ok && result.forms?.some((form) => form.kind === 'base') && (
        <p className="text-xs text-muted-foreground" data-dictionary-restored>
          {t('lookupRestored', {
            forms: result.forms
              .filter((form) => form.kind === 'base')
              .map((form) => form.text)
              .join('、')
          })}
        </p>
      )}
      {result?.ok && result.analysisUnavailable && <Alert>{t('lookupAnalysisUnavailable')}</Alert>}
      {result?.ok && result.englishIndexAvailable === false && /^[a-z]/i.test(query) && (
        <Alert>{t('lookupEnglishNeedsUpdate')}</Alert>
      )}
      {query.trim() && (
        <>
          {(!result?.ok || result.packInstalled) && (
            <Card className="gap-0 py-0" aria-busy={searching} data-dictionary-results>
              {result?.ok &&
                result.entries.map((entry) => (
                  <EntryView
                    key={entry.sourceId}
                    entry={entry}
                    saveDisabled={busy}
                    saveLabel={
                      excerpt && saved.has(entry.sourceId) ? t('lookupRecordEncounter') : undefined
                    }
                    saved={saved.has(entry.sourceId)}
                    speak={speak}
                    askAssistant={askAssistant}
                    packDigest={pack?.sourceDigest}
                    onToggleSave={pack ? () => void toggle(entry, pack.sourceDigest) : undefined}
                  />
                ))}
              {result?.ok &&
                result.entries.length === 0 &&
                result.dictionaries.length === 0 &&
                !searching && (
                  <p className="px-5 py-6 text-sm text-muted-foreground" data-dictionary-empty>
                    {t('dictionaryNoResults')}
                  </p>
                )}
              {result?.ok && result.entries.length === 0 && result.dictionaries.length > 0 && (
                <p className="px-5 py-4 text-sm text-muted-foreground">
                  {t('dictionaryNoBaseResults')}
                </p>
              )}
              {result && !result.ok && !searching && (
                <p className="px-5 py-6 text-sm text-muted-foreground">
                  {t(
                    result.code === 'invalid_query'
                      ? 'dictionaryInvalidQuery'
                      : 'dictionaryLookupFailed'
                  )}
                </p>
              )}
              {result?.ok && result.more && (
                <p
                  className="border-t px-5 py-3 text-xs text-muted-foreground"
                  data-dictionary-more
                >
                  {t('dictionaryMore', { count: result.entries.length })}
                </p>
              )}
            </Card>
          )}
          {result?.ok &&
            !result.packInstalled &&
            result.dictionaries.length === 0 &&
            !searching && (
              <p className="text-sm text-muted-foreground" data-dictionary-empty>
                {t('dictionaryNoResults')}
              </p>
            )}
          {result?.ok &&
            result.dictionaries.map((hits) => (
              <Card
                key={hits.id}
                className="gap-0 overflow-hidden py-0"
                data-dictionary-hits={hits.title}
              >
                <h2 className="border-b px-5 py-2 text-sm font-semibold">{hits.title}</h2>
                {hits.problem && (
                  <p className="px-5 py-3 text-sm text-muted-foreground">
                    {t('dictionaryReadProblem')}
                  </p>
                )}
                {hits.entries.map((entry, index) => (
                  <div key={`${entry.key}:${index}`} className="border-b last:border-b-0">
                    {askAssistant && (
                      <div className="flex flex-wrap gap-1 px-4 pt-2">
                        {(['explain', 'examples'] as const).map((purpose) => (
                          <Button
                            key={purpose}
                            size="xs"
                            variant="outline"
                            data-mdx-ai={purpose}
                            onClick={() => {
                              const template = document.createElement('template')
                              template.innerHTML = entry.html
                              template.content
                                .querySelectorAll('script, style, noscript, template')
                                .forEach((node) => node.remove())
                              askAssistant(purpose, {
                                id: `mdx:${hits.id}:${entry.key}`,
                                kind: 'dictionary',
                                text: entry.key,
                                definition:
                                  template.content.textContent?.trim().slice(0, 8000) ?? '',
                                sourceName: hits.title
                              })
                            }}
                          >
                            {t(purpose === 'explain' ? 'assistantExplain' : 'assistantExamples')}
                          </Button>
                        ))}
                      </div>
                    )}
                    <DictionaryFrame
                      dictionaryId={hits.id}
                      entryKey={entry.key}
                      html={entry.html}
                      styles={hits.styles}
                      style={hits.style}
                      onLookup={onLookup}
                    />
                  </div>
                ))}
              </Card>
            ))}
        </>
      )}
    </>
  )
}
