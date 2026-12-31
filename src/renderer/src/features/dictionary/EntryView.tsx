import { Star } from 'lucide-react'
import { Button } from '@/ui/button'
import { useI18n } from '@/i18n'
import { Badge } from '@/ui/badge'
import type { DictionaryEntry, DictionaryLabel } from '../../../../shared/contracts/dictionary'
import type { AskAssistant } from '../../../../shared/contracts/ai'

// One JMdict entry (0084). Codes such as "v1" are shown with their JMdict label.
const labels = (items: readonly DictionaryLabel[]) => items.map((item) => item.label).join('; ')

export function EntryView({
  entry,
  saved,
  onToggleSave,
  speak,
  askAssistant,
  packDigest,
  saveLabel,
  saveDisabled
}: {
  entry: DictionaryEntry
  // Word list (0086): shown when saving is possible.
  saved?: boolean
  onToggleSave?(): void
  // Read-aloud (0088), supplied by the app.
  speak?: (text: string) => React.ReactNode
  askAssistant?: AskAssistant
  packDigest?: string
  saveLabel?: string
  saveDisabled?: boolean
}): React.JSX.Element {
  const { t } = useI18n()
  const [first, ...otherWritings] = entry.writings
  const headword = first?.text ?? entry.readings[0].text
  const readings = first ? entry.readings : entry.readings.slice(1)
  return (
    <article
      className="space-y-3 border-b px-5 py-4 last:border-b-0"
      data-dictionary-entry={entry.sourceId}
    >
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-2xl font-semibold" lang="ja" data-entry-headword>
          {headword}
        </h2>
        {readings.length > 0 && (
          <span className="text-base text-muted-foreground" lang="ja" data-entry-readings>
            {readings
              .map((reading) =>
                reading.onlyFor.length
                  ? `${reading.text}（${t('onlyFor', { forms: reading.onlyFor.join('、') })}）`
                  : reading.text
              )
              .join('・')}
          </span>
        )}
        {speak?.(headword)}
        {onToggleSave && (
          <Button
            className="ml-auto"
            variant={saved ? 'secondary' : 'outline'}
            size="xs"
            aria-pressed={!!saved}
            disabled={saveDisabled}
            onClick={onToggleSave}
            data-save-word={entry.sourceId}
          >
            <Star className={saved ? 'fill-current' : undefined} aria-hidden="true" />
            {saveLabel ?? t(saved ? 'wordSaved' : 'saveWord')}
          </Button>
        )}
        {entry.common && (
          <Badge variant="outline" className="font-normal text-muted-foreground" data-entry-common>
            {t('commonWord')}
          </Badge>
        )}
      </header>
      {askAssistant && (
        <div className="flex flex-wrap gap-1">
          {(['explain', 'examples'] as const).map((purpose) => (
            <Button
              key={purpose}
              size="xs"
              variant="outline"
              data-dictionary-ai={purpose}
              onClick={() =>
                askAssistant(purpose, {
                  id: `jmdict:${entry.sourceId}`,
                  kind: 'dictionary',
                  text: headword,
                  reading: entry.readings[0].text,
                  definition: entry.senses
                    .map((sense, i) => `${i + 1}. ${sense.glosses.join('; ')}`)
                    .join('\n'),
                  sourceName: 'JMdict',
                  wordTarget: packDigest
                    ? {
                        kind: 'dictionary',
                        entry: {
                          language: 'ja',
                          headword,
                          reading: entry.readings[0].text,
                          source: { kind: 'jmdict', sourceId: entry.sourceId, packDigest }
                        }
                      }
                    : undefined
                })
              }
            >
              {t(purpose === 'explain' ? 'assistantExplain' : 'assistantExamples')}
            </Button>
          ))}
        </div>
      )}
      {otherWritings.length > 0 && (
        <p className="text-sm text-muted-foreground">
          <span>{t('otherForms')}</span>
          <span lang="ja">{otherWritings.map((writing) => writing.text).join('、')}</span>
        </p>
      )}
      <ol className="space-y-2">
        {entry.senses.map((sense, index) => (
          <li key={index} className="flex gap-2 text-sm leading-6">
            <span className="w-5 shrink-0 text-right text-muted-foreground tabular-nums">
              {index + 1}.
            </span>
            <div className="min-w-0 space-y-1">
              {(sense.pos.length > 0 || sense.misc.length > 0 || sense.field.length > 0) && (
                <p className="text-xs text-muted-foreground" lang="en" data-sense-tags>
                  {[
                    labels(sense.pos),
                    labels(sense.field),
                    labels(sense.misc),
                    labels(sense.dialect)
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              )}
              <p lang="en" data-sense-glosses>
                {sense.glosses.join('; ')}
              </p>
              {sense.info.length > 0 && (
                <p className="text-xs text-muted-foreground" lang="en">
                  {sense.info.join('; ')}
                </p>
              )}
              {sense.onlyFor.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  {t('onlyFor', { forms: sense.onlyFor.join('、') })}
                </p>
              )}
              {sense.crossReferences.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  {t('seeAlso', { words: sense.crossReferences.join('、') })}
                </p>
              )}
              {sense.antonyms.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  {t('antonyms', { words: sense.antonyms.join('、') })}
                </p>
              )}
              {sense.examples.map((example, exampleIndex) => (
                <p key={exampleIndex} className="border-l-2 pl-3 text-sm">
                  <span lang="ja">{example.japanese}</span>
                  {example.english && (
                    <span className="block text-muted-foreground" lang="en">
                      {example.english}
                    </span>
                  )}
                </p>
              ))}
            </div>
          </li>
        ))}
      </ol>
    </article>
  )
}
