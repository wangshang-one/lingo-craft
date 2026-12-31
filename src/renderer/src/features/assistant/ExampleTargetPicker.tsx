import { useEffect, useState } from 'react'
import { ChevronsUpDown } from 'lucide-react'
import { useI18n } from '@/i18n'
import { Button } from '@/ui/button'
import { Input } from '@/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/popover'
import type { DictionaryEntry } from '../../../../shared/contracts/dictionary'
import type { ExampleTarget, SavedWord } from '../../../../shared/contracts/words'

export function ExampleTargetPicker({
  disabled,
  onSelect
}: {
  disabled: boolean
  onSelect(target: ExampleTarget): void
}): React.JSX.Element {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [saved, setSaved] = useState<readonly SavedWord[]>([])
  const [digest, setDigest] = useState<string | null>(null)
  const [entries, setEntries] = useState<readonly DictionaryEntry[]>([])
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!open) return
    let current = true
    setFailed(false)
    void Promise.all([window.words.list(), window.dictionary.status()])
      .then(([words, pack]) => {
        if (!current) return
        setSaved(words.ok ? words.words : [])
        setDigest(pack.pack?.sourceDigest ?? null)
        setFailed(!words.ok)
      })
      .catch(() => {
        if (current) setFailed(true)
      })
    return () => {
      current = false
    }
  }, [open])
  useEffect(() => {
    setEntries([])
    if (!open || !digest || !query.trim() || query.trim().length > 64) return
    let current = true
    const timer = setTimeout(() => {
      void window.dictionary
        .lookup(query.trim())
        .then((result) => {
          if (current) setEntries(result.ok ? result.entries.slice(0, 15) : [])
        })
        .catch(() => {
          if (current) setFailed(true)
        })
    }, 200)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [open, query, digest])
  const normalized = query.normalize('NFKC').toLowerCase().trim()
  const words = saved
    .filter((item) =>
      `${item.headword} ${item.reading} ${item.gloss ?? ''}`
        .normalize('NFKC')
        .toLowerCase()
        .includes(normalized)
    )
    .slice(0, 15)
  const choose = (target: ExampleTarget) => {
    onSelect(target)
    setOpen(false)
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="xs" disabled={disabled} data-example-target-picker>
          <ChevronsUpDown aria-hidden="true" />
          {t('exampleChangeTarget')}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-80 max-w-[calc(100vw-2rem)] space-y-2"
        data-example-target-options
      >
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('exampleTargetSearch')}
          aria-label={t('exampleTargetSearch')}
          maxLength={64}
          data-example-target-search
        />
        <p className="text-xs text-muted-foreground">{t('exampleTargetHint')}</p>
        <div className="max-h-64 space-y-2 overflow-y-auto">
          <p className="text-xs font-medium">{t('wordsTab')}</p>
          {words.map((word) => (
            <Button
              key={word.entryId}
              variant="ghost"
              className="h-auto w-full justify-start whitespace-normal text-left"
              size="sm"
              data-example-target-word={word.entryId}
              onClick={() => choose({ kind: 'entry', entryId: word.entryId })}
            >
              <span lang="ja">
                {word.headword} · {word.reading}
              </span>
            </Button>
          ))}
          {!words.length && (
            <p className="text-xs text-muted-foreground">{t('dictionaryNoResults')}</p>
          )}
          <p className="text-xs font-medium">JMdict</p>
          {entries.map((entry) => (
            <Button
              key={entry.sourceId}
              variant="ghost"
              className="h-auto w-full justify-start whitespace-normal text-left"
              size="sm"
              data-example-target-dictionary={entry.sourceId}
              onClick={() =>
                choose({
                  kind: 'dictionary',
                  entry: {
                    language: 'ja',
                    headword: entry.writings[0]?.text ?? entry.readings[0].text,
                    reading: entry.readings[0].text,
                    source: { kind: 'jmdict', sourceId: entry.sourceId, packDigest: digest! }
                  }
                })
              }
            >
              <span lang="ja">
                {entry.writings[0]?.text ?? entry.readings[0].text} · {entry.readings[0].text}
              </span>
            </Button>
          ))}
          {!digest && <p className="text-xs text-muted-foreground">{t('selectionNoPack')}</p>}
        </div>
        {failed && (
          <p role="alert" className="text-xs text-destructive">
            {t('wordsUnavailable')}
          </p>
        )}
      </PopoverContent>
    </Popover>
  )
}
